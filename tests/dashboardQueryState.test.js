const test = require('node:test');
const assert = require('node:assert/strict');

let getViewContentState;
let createQueryRequestGate;
let requestCurrentQueryRefresh;
let resolveQueryState;
test.before(async () => {
    ({
        createQueryRequestGate,
        getViewContentState,
        requestCurrentQueryRefresh,
        resolveQueryState
    } = await import('../dashboard/src/api/queryState.js'));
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

test('a late response for query A cannot replace query B', async () => {
    const gate = createQueryRequestGate();
    gate.setQueryKey('A');
    const requestA = gate.begin('A');
    let resolveA;
    const responseA = new Promise(resolve => { resolveA = resolve; });

    gate.setQueryKey('B');
    const requestB = gate.begin('B');
    let resolveB;
    const responseB = new Promise(resolve => { resolveB = resolve; });
    const accepted = [];
    const acceptWhenCurrent = (request, response) => response.then(data => {
        if (gate.isCurrent(request)) accepted.push(data);
    });

    const pendingA = acceptWhenCurrent(requestA, responseA);
    const pendingB = acceptWhenCurrent(requestB, responseB);
    resolveB('stats B');
    await pendingB;
    resolveA('stats A');
    await pendingA;

    assert.deepEqual(accepted, ['stats B']);
});

test('an action started under query A refreshes the current query B after it completes', async () => {
    const gate = createQueryRequestGate();
    const requests = [];
    gate.setQueryKey('A');
    gate.begin('A');

    let finishAction;
    const action = new Promise(resolve => { finishAction = resolve; });
    gate.setQueryKey('B');
    finishAction();
    await action;
    requestCurrentQueryRefresh(gate, queryKey => {
        if (gate.isQueryCurrent(queryKey)) {
            const request = gate.begin(queryKey);
            requests.push({ queryKey, request });
        }
    });

    assert.deepEqual(requests.map(({ queryKey }) => queryKey), ['B']);
    assert.equal(gate.isCurrent(requests[0].request), true);
});

export function resolveQueryState({ queryKey, resultKey, data, error = '', loading = false }) {
  if (queryKey !== resultKey) {
    return { status: 'loading', data: null, error: '' };
  }

  if (error) {
    return { status: 'error', data: null, error };
  }

  if (loading) {
    return { status: 'loading', data: null, error: '' };
  }

  return { status: 'ready', data, error: '' };
}

export function getViewContentState({ error = '', loading = false, hasRows = false }) {
  if (error) return 'error';
  if (loading) return 'loading';
  return hasRows ? 'rows' : 'empty';
}

export function createQueryRequestGate() {
  let currentQueryKey = null;
  let requestId = 0;

  return {
    setQueryKey(queryKey) {
      currentQueryKey = queryKey;
    },
    begin(queryKey) {
      return { queryKey, requestId: ++requestId };
    },
    isCurrent(request) {
      return request.requestId === requestId && request.queryKey === currentQueryKey;
    },
    isQueryCurrent(queryKey) {
      return queryKey === currentQueryKey;
    },
    requestRefresh(callback) {
      if (currentQueryKey !== null) callback(currentQueryKey);
    }
  };
}

export function requestCurrentQueryRefresh(gate, callback) {
  gate.requestRefresh(callback);
}

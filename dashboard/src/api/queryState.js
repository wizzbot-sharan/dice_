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

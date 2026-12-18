const TOKEN_KEY = 'applywizz_token';
const AUTH_KEY = 'applywizz_auth';

export function getAuthToken() {
  if (typeof localStorage === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function clearStoredAuth() {
  if (typeof localStorage === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(AUTH_KEY);
}

export async function requestJson(url, options = {}, fetchImpl = globalThis.fetch) {
  const token = getAuthToken();
  const headers = new Headers(options.headers || {});
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const response = await fetchImpl(url, { ...options, headers });
  let data;

  try {
    data = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('The server returned invalid JSON. Please try again.');
    }
    throw error;
  }

  if (!response.ok) {
    if (response.status === 401 && !String(url).includes('/api/auth/login')) {
      clearStoredAuth();
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('applywizz:unauthorized'));
      }
    }
    const message = data?.error || data?.message || response.statusText || `Request failed (${response.status})`;
    const error = new Error(message);
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

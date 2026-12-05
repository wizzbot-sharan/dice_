export async function requestJson(url, options = {}, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl(url, options);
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
    const message = data?.error || data?.message || response.statusText || `Request failed (${response.status})`;
    throw new Error(message);
  }

  return data;
}

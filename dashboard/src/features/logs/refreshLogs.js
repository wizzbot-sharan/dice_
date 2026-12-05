export async function refreshLogs(request, { setLogs, setError }) {
  try {
    const data = await request();
    setLogs(Array.isArray(data) ? data : []);
    setError('');
  } catch (error) {
    setError(error.message || 'Unable to load live logs.');
  }
}

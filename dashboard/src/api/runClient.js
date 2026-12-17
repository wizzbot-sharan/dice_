export function classifyRunClientResponse(status, data = {}) {
  if (status === 400 && data.requires_confirmation === true) {
    return { kind: 'confirm-cap', completedCount: data.completed_count };
  }

  if (status >= 200 && status < 300 && data.success) {
    return { kind: 'success', message: data.message };
  }

  return { kind: 'error', message: data.error };
}

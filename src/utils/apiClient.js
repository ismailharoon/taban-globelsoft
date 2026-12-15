// HttpOnly-cookie-first API client (no JWT stored in localStorage to prevent XSS theft)
export async function apiCall(url, { method = 'GET', body = null } = {}) {
  const headers = {};
  const init = {
    method,
    headers,
    credentials: 'include',
    cache: 'no-store'
  };
  if (body !== null && method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }

  const res = await fetch(url, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }

  if (!res.ok || (data && data.ok === false)) {
    const err = new Error(data?.error || `Request failed (HTTP ${res.status})`);
    err.statusCode = res.status;
    throw err;
  }
  return data;
}

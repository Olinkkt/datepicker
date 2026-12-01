/**
 * Requests as the browser makes them: JSON bodies, and the acting person's key (X-Member-Key) for the
 * `as` option, the memberId in the body or the /members/:id/ in the path. Keys handed out by the server are remembered.
 */
export const keys = new Map();

export async function call(base, path, method = 'GET', body, { key, as } = {}) {
  const who = as ?? body?.memberId ?? path.match(/\/members\/([^/]+)\//)?.[1];
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  const memberKey = key ?? keys.get(who);
  if (memberKey) headers['X-Member-Key'] = memberKey;
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.clone().json().catch(() => null);
  if (data?.memberId && data.key) keys.set(data.memberId, data.key);
  return res;
}

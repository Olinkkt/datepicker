/**
 * Requests as the browser makes them: JSON bodies, and the session cookie of the account that is the acting person
 * (the `as` option, the memberId in the body or the /members/:id/ in the path). Creating or joining a space signs up
 * a fresh account for that person, and the server's memberId is remembered with its cookie.
 * `{ stranger: true }` acts as a fresh account that is nobody yet; `{ cookie }` sends that cookie.
 */
export const cookies = new Map(); // memberId -> cookie
const nobody = new Map(); // base -> a signed-in account that is in no space
let made = 0;

export async function signup(base, name = 'Tester', extra = {}) {
  const username = `t${process.pid}-${++made}`;
  const res = await fetch(`${base}/api/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, name: typeof name === 'string' && name.trim() && name.length <= 40 ? name : 'Tester', password: 'heslo-heslo', ...extra }),
  });
  if (!res.ok) throw new Error(`signup failed: ${res.status} ${await res.text()}`);
  return res.headers.get('set-cookie').split(';')[0];
}

const creating = (path, method, body) =>
  method === 'POST' && ((path === '/api/couples' && body?.kind !== 'double') || /^\/api\/couples\/[^/]+\/members$/.test(path));

export async function call(base, path, method = 'GET', body, { cookie, as, stranger } = {}) {
  const who = as ?? body?.memberId ?? path.match(/\/members\/([^/]+)\//)?.[1];
  let session = cookie ?? (stranger ? await signup(base) : cookies.get(who));
  if (!session && creating(path, method, body)) session = await signup(base, body?.name);
  if (!session) {
    if (!nobody.has(base)) nobody.set(base, await signup(base));
    session = nobody.get(base);
  }
  const headers = { Cookie: session, ...(body ? { 'Content-Type': 'application/json' } : {}) };
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.clone().json().catch(() => null);
  if (data?.memberId && res.ok) cookies.set(data.memberId, session);
  return res;
}

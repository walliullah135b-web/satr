/** Plain JavaScript on purpose: Vercel runs these files as they are, with no build step that could differ from local. */

export class Refusal extends Error {
  constructor(status, message, headers = {}) { super(message); this.status = status; this.headers = headers; }
}

export const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers } });

/** Turns thrown refusals into answers, and keeps the details of anything unexpected in the server's log. */
export const answer = (fn) => async (request) => {
  try { return await fn(request, new URL(request.url)); } catch (e) {
    if (e instanceof Refusal) return json({ error: e.message }, e.status, e.headers);
    console.error('Satr', e);
    return json({ error: 'Something went wrong on the server. Try again.' }, 500);
  }
};

/** Changes are only taken from Satr's own pages. */
export function sameSite(request) {
  const origin = request.headers.get('origin');
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host') ?? new URL(request.url).host;
  let from = '';
  try { from = new URL(origin ?? '').host; } catch { /* not a web address */ }
  if (from !== host) throw new Refusal(403, 'This request did not come from Satr.');
}

export async function readJson(request, most = 64_000) {
  const text = await request.text();
  if (text.length > most) throw new Refusal(413, 'That is too much data.');
  let data;
  try { data = JSON.parse(text); } catch { throw new Refusal(400, 'That request could not be read.'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Refusal(400, 'That request could not be read.');
  return data;
}

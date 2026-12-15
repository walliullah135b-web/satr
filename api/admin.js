import { ownerOnly } from './_lib/auth.js';
import { answer, json, readJson, Refusal } from './_lib/http.js';
import { addPhoto, arrange, describe, forOwner, load, publish, remove, write } from './_lib/site.js';

/** Vercel takes at most 4.5 MB per request. The dashboard shrinks photos well below this before sending. */
const MOST = 4_000_000;

export const GET = answer(async (request) => { ownerOnly(request); return json(forOwner((await load()).state)); });

/** Upload: the photo itself is the body. */
export const POST = answer(async (request, url) => {
  ownerOnly(request);
  if (Number(request.headers.get('content-length')) > MOST) throw new Refusal(413, 'That photo is too large.');
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MOST) throw new Refusal(413, 'That photo is too large.');
  const q = url.searchParams;
  return json(forOwner(await addPhoto(body, { name: q.get('name'), width: q.get('width'), height: q.get('height'), replace: q.get('replace') })));
});

export const PUT = answer(async (request) => {
  ownerOnly(request);
  const data = await readJson(request);
  if (data.do === 'arrange') return json(forOwner(await arrange(data.draft ?? {})));
  if (data.do === 'describe') return json(forOwner(await describe(String(data.id), data.alt)));
  if (data.do === 'write') return json(forOwner(await write(data.text)));
  if (data.do === 'publish') return json(forOwner(await publish()));
  throw new Refusal(400, 'That request could not be read.');
});

export const DELETE = answer(async (request, url) => { ownerOnly(request); return json(forOwner(await remove(url.searchParams.get('id') ?? ''))); });

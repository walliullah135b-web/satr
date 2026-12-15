import { answer, json } from './_lib/http.js';
import { readPhoto, TYPES } from './_lib/site.js';

/** One website photo. Every upload gets a new name, so browsers may keep it for good. */
export const GET = answer(async (request, url) => {
  const file = url.searchParams.get('file') ?? '';
  if (!/^[0-9a-f-]{36}\.(webp|jpg|png)$/.test(file)) return json({ error: 'No such photo.' }, 404);
  const found = await readPhoto(file);
  if (!found) return json({ error: 'No such photo.' }, 404);
  return new Response(found.body, {
    headers: {
      'Content-Type': TYPES[file.split('.')[1]], 'Cache-Control': 'public, max-age=31536000, immutable', 'Vercel-CDN-Cache-Control': 'max-age=86400',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'", 'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
});

import { answer, json } from './_lib/http.js';
import { load } from './_lib/site.js';

/** The photos visitors see. Vercel keeps the answer for 30 seconds, so a busy day does not use up the store's free reads. */
export const GET = answer(async () => {
  const { state } = await load();
  return json(state.live, 200, { 'Cache-Control': 'public, max-age=0, must-revalidate', 'Vercel-CDN-Cache-Control': 'max-age=30' });
});

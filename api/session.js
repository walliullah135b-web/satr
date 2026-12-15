import { isOwner, login, logout } from './_lib/auth.js';
import { answer, json, readJson, sameSite } from './_lib/http.js';

export const GET = answer(async (request) => json({ owner: isOwner(request) }));

export const POST = answer(async (request) => {
  const { name, password } = await readJson(request, 2000);
  return json({ owner: true }, 200, { 'Set-Cookie': await login(request, name, password) });
});

export const DELETE = answer(async (request) => {
  sameSite(request);
  return json({ owner: false }, 200, { 'Set-Cookie': logout() });
});

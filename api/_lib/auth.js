import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Refusal, sameSite } from './http.js';

const hashPassword = promisify(scrypt);
const COOKIE = '__Host-satr-owner';
const HOURS = 8;

/**
 * ADMIN_PASSWORD_HASH looks like scrypt.32768.8.1.<salt>.<hash>. `npm run admin:password` makes it.
 * It must match completely: a 16-byte salt and a 32-byte hash, written as exactly 22 and 43 characters.
 * Anything shorter, longer or altered in form turns the login off, because a cut-off hash could match any password.
 */
const HASH = /^scrypt\.(32768)\.(8)\.(1)\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;
function settings() {
  const { ADMIN_EMAIL: email, ADMIN_USERNAME: username, ADMIN_PASSWORD_HASH: hash, ADMIN_SESSION_SECRET: secret } = process.env;
  const parts = HASH.exec((hash ?? '').trim());
  if (!email || !parts || !secret || secret.trim().length < 32) {
    throw new Refusal(503, 'Admin login is not set up yet. The README explains how.');
  }
  const [, N, r, p, salt, key] = parts;
  return { names: [email, username].filter(Boolean).map(tidy), hash: hash.trim(), secret: secret.trim(), cost: { N: +N, r: +r, p: +p, maxmem: 128 * 1024 * 1024 }, salt: Buffer.from(salt, 'base64url'), key: Buffer.from(key, 'base64url') };
}

const tidy = (s) => String(s).trim().toLowerCase();
const same = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/**
 * Slows down guessing. Each running copy of the server counts for itself, so this is a second line of defence:
 * the first is a long password with a slow hash.
 */
const tries = new Map();
const WINDOW = 15 * 60_000;
const MOST = 5;
function count(request) {
  const now = Date.now();
  for (const [k, v] of tries) if (now - v.since > WINDOW) tries.delete(k);
  // Vercel sets this header itself. There is no limit across all addresses, because then anyone could lock the owner out.
  const ip = (request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for') ?? 'unknown').split(',')[0].trim();
  const t = tries.get(ip) ?? { n: 0, since: now };
  if (t.n >= MOST) {
    const wait = Math.ceil((t.since + WINDOW - now) / 1000);
    throw new Refusal(429, `Too many attempts. Try again in ${Math.ceil(wait / 60)} min.`, { 'Retry-After': String(wait) });
  }
  // Counted before the password is checked, so many attempts at once cannot slip through.
  t.n++;
  tries.set(ip, t);
  return () => tries.delete(ip);
}

/** The signing key also depends on the login itself, so changing the password or email ends every session. */
const sign = (s, text) => createHmac('sha256', createHmac('sha256', s.secret).update(`${s.hash} ${s.names.join(' ')}`).digest()).update(text).digest('base64url');
const cookie = (value, age) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;

export async function login(request, name, password) {
  const s = settings();
  sameSite(request);
  const forgive = count(request);
  const given = await hashPassword(String(password ?? '').slice(0, 200).normalize('NFKC'), s.salt, s.key.length, s.cost);
  // Everything is checked every time, so the answer and how long it takes never say which part was wrong.
  const right = timingSafeEqual(given, s.key);
  const known = s.names.map((n) => same(n, tidy(name ?? ''))).includes(true);
  if (!right || !known) throw new Refusal(401, 'That login is not right.');
  forgive();
  const text = `${Date.now() + HOURS * 3600_000}.${randomBytes(12).toString('base64url')}`;
  return cookie(`${text}.${sign(s, text)}`, HOURS * 3600);
}

export const logout = () => cookie('', 0);

export function isOwner(request) {
  const s = settings();
  const found = (request.headers.get('cookie') ?? '').split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
  if (!found) return false;
  const [until, nonce, mark] = found.slice(COOKIE.length + 1).split('.');
  return !!mark && same(mark, sign(s, `${until}.${nonce}`)) && Number(until) > Date.now();
}

/** Every admin request goes through here first. Anything that changes something must also come from Satr's own pages. */
export function ownerOnly(request) {
  if (!isOwner(request)) throw new Refusal(401, 'Log in first.');
  if (request.method !== 'GET') sameSite(request);
}

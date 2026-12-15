/** Run with `npm run admin:password`. Asks for a password and prints the settings to paste into Vercel. Nothing is saved or sent. */
import { randomBytes, scryptSync } from 'node:crypto';

const ask = (label) => new Promise((ok) => {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) { console.error('Run this in a terminal window.'); process.exit(1); }
  stdout.write(label);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  let text = '';
  const on = (chunk) => {
    for (const c of chunk) {
      if (c === '\u0003') { stdout.write('\n'); process.exit(1); }
      if (c === '\r' || c === '\n') { stdin.setRawMode(false); stdin.pause(); stdin.off('data', on); stdout.write('\n'); ok(text); return; }
      if (c === '\u007f' || c === '\b') text = [...text].slice(0, -1).join('');
      else if (c >= ' ') text += c;
    }
  };
  stdin.on('data', on);
});

const password = await ask('New admin password (nothing shows while you type): ');
if ([...password].length < 14) { console.error('Use at least 14 characters. Four or five random words work well.'); process.exit(1); }
if (password.length > 200) { console.error('Use at most 200 characters.'); process.exit(1); }
if ((await ask('Type it again: ')) !== password) { console.error('Those did not match. Nothing was made.'); process.exit(1); }

const [N, r, p] = [32768, 8, 1];
const salt = randomBytes(16);
const key = scryptSync(password.normalize('NFKC'), salt, 32, { N, r, p, maxmem: 128 * 1024 * 1024 });
console.log(`
Add these in Vercel under Settings, Environment Variables. Keep them private.

ADMIN_PASSWORD_HASH=scrypt.${N}.${r}.${p}.${salt.toString('base64url')}.${key.toString('base64url')}
ADMIN_SESSION_SECRET=${randomBytes(32).toString('base64url')}

Also add ADMIN_EMAIL with the email you log in with. ADMIN_USERNAME is optional.
`);

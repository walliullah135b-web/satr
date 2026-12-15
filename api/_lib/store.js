import { Refusal } from './http.js';

/**
 * Where website photos live: a private Vercel Blob store. Visitors' videos never come here.
 * On your own computer, without a store, files go to the .data folder instead.
 */
const connected = () => !!(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

async function local() {
  if (process.env.VERCEL) throw new Refusal(503, 'Photo storage is not connected yet. The README explains how.');
  const fs = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = await import('node:path');
  const at = (name) => path.join(process.cwd(), '.data', name);
  const tag = (body) => createHash('sha256').update(body).digest('hex');
  return {
    async read(name) {
      try { const body = fs.readFileSync(at(name)); return { body, tag: tag(body) }; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
    },
    // Compared and written in one go, so two changes at the same moment cannot overwrite each other.
    async write(name, body, type, was) {
      if (was !== undefined && ((fs.existsSync(at(name)) ? tag(fs.readFileSync(at(name))) : null) !== was)) throw new Refusal(409, CONFLICT);
      fs.mkdirSync(path.dirname(at(name)), { recursive: true });
      fs.writeFileSync(at(name), body);
    },
    async remove(names) { for (const n of names) fs.rmSync(at(n), { force: true }); },
  };
}

async function blob() {
  const { del, get, put, BlobPreconditionFailedError } = await import('@vercel/blob');
  return {
    async read(name, fresh) {
      const found = await get(name, { access: 'private', useCache: !fresh });
      return found?.stream ? { body: Buffer.from(await new Response(found.stream).arrayBuffer()), tag: found.blob.etag.replace(/^W\//, '') } : null;
    },
    /** `was` is the version the change was based on, or null when there should not be a file yet. */
    async write(name, body, type, was) {
      const guard = was === undefined || was === null ? { allowOverwrite: false } : { ifMatch: was };
      try {
        await put(name, body, { access: 'private', contentType: type, addRandomSuffix: false, cacheControlMaxAge: type === 'application/json' ? 60 : 31_536_000, ...guard });
      } catch (e) {
        if (e instanceof BlobPreconditionFailedError || /already exists/i.test(e?.message ?? '')) throw new Refusal(409, CONFLICT);
        throw e;
      }
    },
    async remove(names) { if (names.length) await del(names); },
  };
}

const CONFLICT = 'The photos were changed in another window. Reload to see the latest.';
export const store = () => (connected() ? blob() : local());

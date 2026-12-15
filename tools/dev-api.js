import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadEnv } from 'vite';

/** Runs the files in api/ on your own computer, the way Vercel does online. Not part of the built site. */
export function api() {
  const attach = (server) => {
    const { root, mode } = server.config;
    const env = loadEnv(mode, root, '');
    for (const k of Object.keys(env)) if (/^(ADMIN|BLOB)_/.test(k)) process.env[k] ??= env[k];
    server.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (/^\/admin\/?$/.test(url.pathname)) { req.url = '/index.html'; return next(); }
      const name = /^\/api\/([a-z]+)$/.exec(url.pathname)?.[1];
      const file = name && path.join(root, 'api', `${name}.js`);
      if (!file || !existsSync(file)) return url.pathname.startsWith('/api/') ? res.writeHead(404).end() : next();
      const handler = (await import(pathToFileURL(file).href))[req.method];
      if (!handler) return res.writeHead(405).end();
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const answer = await handler(new Request(url, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'), body: chunks.length ? Buffer.concat(chunks) : undefined }));
      res.writeHead(answer.status, Object.fromEntries(answer.headers));
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
  };
  return { name: 'satr-api', configureServer: attach, configurePreviewServer: attach };
}

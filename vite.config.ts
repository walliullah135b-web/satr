import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import hosting from './vercel.json' with { type: 'json' };
import { api } from './tools/dev-api.js';

// These let the CPU fallback use several threads. Any host serving the built app should send them too.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react(), api()],
  worker: { format: 'es' },
  server: { headers },
  // The built app is tried out with exactly the rules it gets online.
  preview: { headers: Object.fromEntries(hosting.headers.filter((h) => h.source !== '/admin').flatMap((h) => h.headers.map((x) => [x.key, x.value]))) },
  optimizeDeps: { exclude: ['onnxruntime-web'], include: ['mediabunny', '@vladmandic/human'] },
  build: { chunkSizeWarningLimit: 2500, target: 'es2022' },
});

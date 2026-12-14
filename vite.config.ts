import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// These let the CPU fallback use several threads. Any host serving the built app should send them too.
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  server: { headers },
  preview: { headers },
  optimizeDeps: { exclude: ['onnxruntime-web'], include: ['mediabunny', '@vladmandic/human'] },
  build: { chunkSizeWarningLimit: 2500, target: 'es2022' },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const target = process.env.SWARM_SERVER ?? 'http://localhost:8787';
const proxy = { '/socket.io': { target, ws: true, changeOrigin: true }, '/api': { target, changeOrigin: true } };

export default defineConfig({
  plugins: [react()],
  worker: { format: 'es' },
  server: { port: 5173, proxy },
  preview: { port: 4173, proxy },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const serverPort = Number(process.env.PORT ?? 8787);

/**
 * Modes:
 *  - default : UI talks to the Node server over WebSocket (/ws)
 *  - pages   : standalone build for GitHub Pages — the engine runs in the browser
 */
export default defineConfig(({ mode }) => {
  const standalone = mode === 'pages';
  return {
    root: fileURLToPath(new URL('./src/web', import.meta.url)),
    base: standalone ? (process.env.PAGES_BASE ?? '/tase-trader/') : '/',
    plugins: [react()],
    define: { __STANDALONE__: JSON.stringify(standalone) },
    build: {
      outDir: fileURLToPath(new URL(standalone ? './dist/pages' : './dist/web', import.meta.url)),
      emptyOutDir: true,
    },
    server: {
      port: 5173,
      proxy: {
        '/ws': { target: `ws://localhost:${serverPort}`, ws: true },
        '/api': { target: `http://localhost:${serverPort}` },
      },
    },
  };
});

import { resolve } from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const appRoot = import.meta.dirname;
const webOutDir = resolve(appRoot, 'dist-web');

export default defineConfig(({ mode }) => {
  const loaded = { ...loadEnv(mode, appRoot, ''), ...process.env };
  const release = mode === 'web-release';

  return {
    root: resolve(appRoot, 'web'),
    publicDir: resolve(appRoot, 'web/public'),
    base: './',
    plugins: [
      nimiAppVitePlugin({
        root: appRoot,
        env: loaded,
        release,
        credentialMode: 'same-origin-cookie',
      }),
      react(),
      tailwindcss(),
    ],
    build: {
      outDir: webOutDir,
      emptyOutDir: true,
    },
    server: {
      watch: { ignored: ['**/.nimi/local/**', '**/.tmp/**'] },
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    },
  };
});

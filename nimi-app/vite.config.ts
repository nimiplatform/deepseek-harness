import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { parseAppManifestV2, projectShellBootstrapFromManifest } from '@nimiplatform/app-tools/vite';

const shellBootstrap = projectShellBootstrapFromManifest(
  parseAppManifestV2(readFileSync(resolve(import.meta.dirname, 'nimi.app.yaml'), 'utf8')),
  { carrier: 'native' },
);

export default defineConfig({
  base: './',
  define: {
    __NIMI_APP_SHELL_BOOTSTRAP__: JSON.stringify(shellBootstrap),
  },
  plugins: [react(), tailwindcss()],
  build: { outDir: '../apps/desktop/lib/nimi', emptyOutDir: true },
  resolve: { dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'] },
});

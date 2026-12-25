// Build config for the Rust Admin runtime frontend bundle (frontend/frontend.mjs).
// Lib mode, everything inlined (React included) — see Catalyst docs
// "Runtime frontends (frontend.mjs)". Served from /plugins-assets/rust-admin/.
//
// When this folder lives inside the catalyst-plugins clone the official
// `node scripts/build-bundles.mjs` picks it up automatically; for a standalone
// folder run `npm install && npm run build` here.
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { existsSync } from 'node:fs';
import path from 'path';

const pluginDir = import.meta.dirname;
// Inside the clone the shared SDK lives in the sibling `sdk-frontend` folder.
const repoRoot = path.resolve(pluginDir, '..');
const sdkEntry = path.resolve(repoRoot, 'sdk-frontend', 'index.ts');
// Standalone fallback with the same public contract (used only when the
// sibling sdk-frontend is absent).
const sdkShim = path.resolve(pluginDir, 'frontend', 'sdk-shim.ts');

export default defineConfig({
  plugins: [react()],
  // Browser bundle: never reference Node's `process` (React's dev/prod
  // selector must fold to production at build time).
  define: { 'process.env.NODE_ENV': '"production"' },
  resolve: {
    alias: [
      {
        find: '@catalyst/plugin-sdk/frontend',
        replacement: existsSync(sdkEntry) ? sdkEntry : sdkShim,
      },
    ],
  },
  build: {
    lib: {
      entry: path.resolve(pluginDir, 'frontend/index.ts'),
      formats: ['es'],
      fileName: () => 'frontend.mjs',
    },
    outDir: 'dist',
    emptyOutDir: true,
    cssCodeSplit: false,
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
});

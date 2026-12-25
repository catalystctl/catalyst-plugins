#!/usr/bin/env node
/**
 * Moves the Vite lib-mode output `dist/frontend.mjs` into `frontend/frontend.mjs`
 * (the file the panel serves from /plugins-assets/rust-admin/) and removes the
 * temporary `dist` folder. Mirrors scripts/build-bundles.mjs from the
 * catalyst-plugins repository so a standalone `npm run build` produces the
 * exact same layout.
 */
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const pluginDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(pluginDir, 'dist', 'frontend.mjs');
const targetDir = path.join(pluginDir, 'frontend');
const target = path.join(targetDir, 'frontend.mjs');

if (!existsSync(out)) {
  console.error(`expected ${out} after "vite build" — run vite build first`);
  process.exit(1);
}
mkdirSync(targetDir, { recursive: true });
renameSync(out, target);
rmSync(path.join(pluginDir, 'dist'), { recursive: true, force: true });
console.log(`built ${target}`);

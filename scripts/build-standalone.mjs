#!/usr/bin/env node
/**
 * Builds a single-file IIFE bundle (`dist/browse-cache.iife.js`) for quick
 * testing in Pear Desktop DevTools or injection into `app.asar`.
 */

import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const outDir = resolve(repoRoot, 'dist');
const outFile = resolve(outDir, 'browse-cache.iife.js');

mkdirSync(outDir, { recursive: true });

await build({
  entryPoints: [resolve(repoRoot, 'src', 'standalone.ts')],
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: ['chrome120'],
  minify: false,
  outfile: outFile,
  banner: {
    js: '// Pear Desktop browse-cache (standalone bundle) — paste into DevTools Console or inject via scripts/patch-asar.mjs',
  },
});

console.log(`Built standalone bundle: ${outFile}`);

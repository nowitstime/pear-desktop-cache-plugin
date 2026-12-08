#!/usr/bin/env node
/**
 * Injects the standalone `dist/browse-cache.iife.js` bundle into an installed
 * Pear Desktop `app.asar` (backing up the original to `app.asar.bak`), or
 * restores the backup with `--restore`.
 *
 * Requires `@electron/asar` (invoked automatically via `npx -y @electron/asar`).
 *
 * Usage:
 *   node scripts/patch-asar.mjs /path/to/resources/app.asar
 *   node scripts/patch-asar.mjs /path/to/resources/app.asar --restore
 */

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const START_MARKER = '/* __PEAR_BROWSE_CACHE_START__ */';
const END_MARKER = '/* __PEAR_BROWSE_CACHE_END__ */';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const bundlePath = resolve(repoRoot, 'dist', 'browse-cache.iife.js');

const args = process.argv.slice(2);
const restore = args.includes('--restore');
const asarArg = args.find((arg) => !arg.startsWith('--'));

if (!asarArg) {
  console.error(
    'Usage:\n  node scripts/patch-asar.mjs <path-to-app.asar>\n  node scripts/patch-asar.mjs <path-to-app.asar> --restore',
  );
  process.exit(1);
}

const asarPath = resolve(asarArg);
const backupPath = `${asarPath}.bak`;

if (restore) {
  if (!existsSync(backupPath)) {
    console.error(`Error: backup file not found at ${backupPath}`);
    process.exit(1);
  }
  copyFileSync(backupPath, asarPath);
  console.log(`Restored ${asarPath} from ${backupPath}`);
  process.exit(0);
}

if (!existsSync(asarPath)) {
  console.error(`Error: ${asarPath} does not exist.`);
  process.exit(1);
}

if (!existsSync(bundlePath)) {
  console.error(
    `Error: ${bundlePath} not found. Run "pnpm build:standalone" first.`,
  );
  process.exit(1);
}

const npxCmd = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const workDir = mkdtempSync(join(tmpdir(), 'pear-browse-cache-asar-'));

try {
  if (!existsSync(backupPath)) {
    copyFileSync(asarPath, backupPath);
    console.log(`Backed up original ASAR to ${backupPath}`);
  } else {
    console.log(`Keeping existing backup at ${backupPath}`);
  }

  console.log(`Extracting ${asarPath}...`);
  execFileSync(npxCmd, ['-y', '@electron/asar', 'extract', asarPath, workDir], {
    stdio: 'inherit',
  });

  // Locate the renderer JS entry the same way Pear Desktop's src/index.ts does.
  const rendererDir = resolve(workDir, 'dist', 'renderer');
  const indexHtmlPath = resolve(rendererDir, 'index.html');
  if (!existsSync(indexHtmlPath)) {
    throw new Error(
      `Could not find ${indexHtmlPath}. Is this a Pear Desktop app.asar?`,
    );
  }

  const indexHtml = readFileSync(indexHtmlPath, 'utf8');
  const scriptMatch = indexHtml.match(/<script[^>]+src=["']([^"']+)["']/i);
  if (!scriptMatch) {
    throw new Error(`Could not locate renderer <script src="..."> in ${indexHtmlPath}`);
  }

  const rendererScriptPath = resolve(rendererDir, scriptMatch[1]);
  if (!existsSync(rendererScriptPath)) {
    throw new Error(`Renderer script not found at ${rendererScriptPath}`);
  }

  let rendererCode = readFileSync(rendererScriptPath, 'utf8');
  const bundleCode = readFileSync(bundlePath, 'utf8');
  const injectedBlock = `\n${START_MARKER}\n${bundleCode}\n${END_MARKER}\n`;

  const existingStart = rendererCode.indexOf(START_MARKER);
  const existingEnd = rendererCode.indexOf(END_MARKER);
  if (existingStart !== -1 && existingEnd !== -1 && existingEnd > existingStart) {
    rendererCode =
      rendererCode.slice(0, existingStart) +
      injectedBlock.trimStart() +
      rendererCode.slice(existingEnd + END_MARKER.length);
    console.log(`Updated existing browse-cache injection in ${rendererScriptPath}`);
  } else {
    rendererCode += injectedBlock;
    console.log(`Injected browse-cache bundle into ${rendererScriptPath}`);
  }

  writeFileSync(rendererScriptPath, rendererCode, 'utf8');

  console.log(`Repacking ${asarPath}...`);
  execFileSync(npxCmd, ['-y', '@electron/asar', 'pack', workDir, asarPath], {
    stdio: 'inherit',
  });

  console.log(
    `Done! Restart Pear Desktop to activate browse-cache.\nTo undo: node scripts/patch-asar.mjs "${asarPath}" --restore`,
  );
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

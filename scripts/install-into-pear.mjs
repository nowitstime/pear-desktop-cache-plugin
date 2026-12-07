#!/usr/bin/env node
/**
 * Copies src/plugins/browse-cache/ into a local pear-devs/pear-desktop checkout
 * and merges the English i18n keys into src/i18n/resources/en.json.
 *
 * Usage:
 *   node scripts/install-into-pear.mjs /path/to/pear-desktop [--dry-run]
 */

import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const targetArg = args.find((arg) => !arg.startsWith('--'));

if (!targetArg) {
  console.error(
    'Usage: node scripts/install-into-pear.mjs <path-to-pear-desktop> [--dry-run]',
  );
  process.exit(1);
}

const pearRoot = resolve(targetArg);
const pearPluginsDir = resolve(pearRoot, 'src', 'plugins');
const pearEnJsonPath = resolve(pearRoot, 'src', 'i18n', 'resources', 'en.json');

if (!existsSync(pearPluginsDir)) {
  console.error(`Error: ${pearPluginsDir} does not exist. Is this a pear-desktop checkout?`);
  process.exit(1);
}

const sourcePluginDir = resolve(repoRoot, 'src', 'plugins', 'browse-cache');
const destPluginDir = resolve(pearPluginsDir, 'browse-cache');
const sourceI18nPath = resolve(sourcePluginDir, 'i18n', 'en.json');

if (dryRun) {
  console.log(`[dry-run] Would copy ${sourcePluginDir} -> ${destPluginDir} (excluding i18n/)`);
} else {
  mkdirSync(destPluginDir, { recursive: true });
  cpSync(sourcePluginDir, destPluginDir, {
    recursive: true,
    force: true,
    filter: (src) => {
      const normalized = src.replace(/\\/g, '/');
      return !normalized.endsWith('/i18n') && !normalized.includes('/i18n/');
    },
  });
  console.log(`Copied plugin files to ${destPluginDir}`);
}

if (!existsSync(pearEnJsonPath)) {
  console.warn(`Warning: ${pearEnJsonPath} not found; skipping i18n merge.`);
  process.exit(0);
}

const pluginTranslations = JSON.parse(readFileSync(sourceI18nPath, 'utf8'));
const pearEn = JSON.parse(readFileSync(pearEnJsonPath, 'utf8'));

if (!pearEn.plugins || typeof pearEn.plugins !== 'object') {
  pearEn.plugins = {};
}

const mergedPlugins = Object.fromEntries(
  Object.entries({
    ...pearEn.plugins,
    'browse-cache': pluginTranslations,
  }).sort(([a], [b]) => a.localeCompare(b)),
);

pearEn.plugins = mergedPlugins;

if (dryRun) {
  console.log(`[dry-run] Would merge plugins["browse-cache"] into ${pearEnJsonPath}`);
} else {
  writeFileSync(pearEnJsonPath, `${JSON.stringify(pearEn, null, 2)}\n`, 'utf8');
  console.log(`Merged plugins["browse-cache"] i18n keys into ${pearEnJsonPath}`);
}

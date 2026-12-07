// Local shim mirroring pear-devs/pear-desktop's src/i18n/index.ts.
// Resolves translation keys from src/plugins/browse-cache/i18n/en.json during tests.

import enPluginTranslations from '../src/plugins/browse-cache/i18n/en.json';

function lookupKey(obj: unknown, path: string[]): string | undefined {
  let current: unknown = obj;
  for (const segment of path) {
    if (
      current !== null &&
      typeof current === 'object' &&
      segment in (current as Record<string, unknown>)
    ) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return typeof current === 'string' ? current : undefined;
}

export const t = (key: string): string => {
  const prefix = 'plugins.browse-cache.';
  if (key.startsWith(prefix)) {
    const subPath = key.slice(prefix.length).split('.');
    const resolved = lookupKey(enPluginTranslations, subPath);
    if (resolved !== undefined) return resolved;
  }
  return key;
};

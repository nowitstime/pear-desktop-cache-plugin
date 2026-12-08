/**
 * Standalone browser/DevTools entrypoint for Pear Desktop `browse-cache`.
 *
 * Usage:
 * - Paste the compiled `dist/browse-cache.iife.js` into Pear Desktop DevTools Console
 *   (Ctrl+Shift+I / Cmd+Opt+I), or inject it via `scripts/patch-asar.mjs`.
 * - Control at runtime via `window.__pearBrowseCache`.
 */

import { DEFAULT_CONFIG } from './plugins/browse-cache/constants';
import {
  BrowseFetchInterceptor,
  type BrowseCacheEvent,
} from './plugins/browse-cache/interceptor';
import { BrowseCacheStore } from './plugins/browse-cache/storage';
import type { BrowseCacheConfig, FetchTarget } from './plugins/browse-cache/types';

export interface StandaloneStatus {
  installed: boolean;
  cachePlaylists: boolean;
  debug: boolean;
  memoryEntries: number;
  hits: number;
  misses: number;
}

export interface StandaloneBrowseCacheController {
  status: () => StandaloneStatus;
  setCachePlaylists: (enabled: boolean) => Promise<void>;
  setDebug: (enabled: boolean) => void;
  clear: () => Promise<void>;
  stop: () => void;
  waitForPendingWrites: () => Promise<void>;
}

export interface InstallStandaloneOptions {
  target?: FetchTarget & { __pearBrowseCache?: StandaloneBrowseCacheController };
  cachePlaylists?: boolean;
  debug?: boolean;
  indexedDB?: IDBFactory | null;
  dbName?: string;
  silent?: boolean;
}

function showYouTubeMusicToast(message: string): void {
  if (typeof document === 'undefined') return;
  const app = document.querySelector('ytmusic-app') as
    | (HTMLElement & {
        handleAddToToastAction?: (action: {
          addToToastAction: {
            item: {
              notificationTextRenderer: {
                successResponseText: { simpleText: string };
              };
            };
          };
        }) => void;
      })
    | null;

  app?.handleAddToToastAction?.({
    addToToastAction: {
      item: {
        notificationTextRenderer: {
          successResponseText: { simpleText: message },
        },
      },
    },
  });
}

export function installStandaloneBrowseCache(
  options: InstallStandaloneOptions = {},
): StandaloneBrowseCacheController {
  const target =
    options.target ??
    (globalThis as unknown as FetchTarget & {
      __pearBrowseCache?: StandaloneBrowseCacheController;
    });

  // Make re-pasting in DevTools idempotent.
  target.__pearBrowseCache?.stop();

  const config: BrowseCacheConfig = {
    ...DEFAULT_CONFIG,
    enabled: true,
    cachePlaylists: options.cachePlaylists ?? false,
  };

  let debug = options.debug ?? true;
  let hits = 0;
  let misses = 0;

  const store = new BrowseCacheStore({
    dbName: options.dbName,
    indexedDB: options.indexedDB,
  });

  const onEvent = (event: BrowseCacheEvent) => {
    if (event.type === 'hit') {
      hits += 1;
    } else {
      misses += 1;
    }
    if (debug) {
      const label = event.type === 'hit' ? 'HIT' : 'MISS';
      console.log(
        `[browse-cache] ${label} (${event.durationMs.toFixed(1)} ms) [${event.entityType}] ${event.key}`,
      );
    }
  };

  const interceptor = new BrowseFetchInterceptor({
    store,
    getConfig: () => config,
    target,
    onEvent,
  });

  interceptor.install();

  const controller: StandaloneBrowseCacheController = {
    status: () => ({
      installed: interceptor.isInstalled(),
      cachePlaylists: config.cachePlaylists,
      debug,
      memoryEntries: store.getMemorySize(),
      hits,
      misses,
    }),
    setCachePlaylists: async (enabled: boolean) => {
      const wasEnabled = config.cachePlaylists;
      config.cachePlaylists = Boolean(enabled);
      if (wasEnabled && !config.cachePlaylists) {
        await store.deleteByEntityType('playlist');
      }
      if (!options.silent) {
        console.log(
          `[browse-cache] cachePlaylists = ${config.cachePlaylists}`,
        );
      }
    },
    setDebug: (enabled: boolean) => {
      debug = Boolean(enabled);
    },
    clear: async () => {
      await store.clear();
      showYouTubeMusicToast('Browse cache cleared');
      if (!options.silent) {
        console.log('[browse-cache] Cache cleared');
      }
    },
    stop: () => {
      interceptor.uninstall();
      store.close();
      if (target.__pearBrowseCache === controller) {
        delete target.__pearBrowseCache;
      }
      if (!options.silent) {
        console.log('[browse-cache] Stopped and restored original window.fetch');
      }
    },
    waitForPendingWrites: () => interceptor.waitForPendingWrites(),
  };

  target.__pearBrowseCache = controller;

  if (!options.silent) {
    console.log(
      '[browse-cache] Active! Inspect/control via window.__pearBrowseCache (.status(), .setCachePlaylists(true), .clear(), .setDebug(false), .stop())',
    );
  }

  return controller;
}

// Auto-install when executed directly in a browser/Electron renderer context
// (skipped during Node/Vitest module imports).
if (typeof window !== 'undefined' && typeof window.fetch === 'function') {
  installStandaloneBrowseCache({
    target: window as unknown as FetchTarget & {
      __pearBrowseCache?: StandaloneBrowseCacheController;
    },
  });
}

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import plugin from '../src/plugins/browse-cache';
import { CACHE_HIT_HEADER, IPC_CLEAR_CACHE } from '../src/plugins/browse-cache/constants';
import type { BrowseCacheConfig } from '../src/plugins/browse-cache/types';
import type { MenuContext, RendererContext } from '@/types/contexts';

const BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse';

describe('browse-cache plugin lifecycle & menu', () => {
  let originalWindow: unknown;
  let originalDocument: unknown;
  let originalIndexedDB: unknown;
  let networkFetch: ReturnType<typeof vi.fn<typeof globalThis.fetch>>;
  let toastSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    originalWindow = (globalThis as Record<string, unknown>).window;
    originalDocument = (globalThis as Record<string, unknown>).document;
    originalIndexedDB = (globalThis as Record<string, unknown>).indexedDB;

    networkFetch = vi.fn<typeof globalThis.fetch>(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    toastSpy = vi.fn();
    (globalThis as Record<string, unknown>).indexedDB = new IDBFactory();
    (globalThis as Record<string, unknown>).window = {
      fetch: networkFetch,
      location: { origin: 'https://music.youtube.com' },
    };
    (globalThis as Record<string, unknown>).document = {
      querySelector: vi.fn((selector: string) =>
        selector === 'ytmusic-app'
          ? { handleAddToToastAction: toastSpy }
          : null,
      ),
    };
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = originalWindow;
    }

    if (originalDocument === undefined) {
      delete (globalThis as Record<string, unknown>).document;
    } else {
      (globalThis as Record<string, unknown>).document = originalDocument;
    }

    if (originalIndexedDB === undefined) {
      delete (globalThis as Record<string, unknown>).indexedDB;
    } else {
      (globalThis as Record<string, unknown>).indexedDB = originalIndexedDB;
    }
  });

  it('exposes expected metadata, defaults, and menu items', async () => {
    expect(plugin.name()).toBe('Browse Cache');
    expect(plugin.restartNeeded).toBe(false);
    expect(plugin.config).toEqual({ enabled: false, cachePlaylists: false });

    const setConfig = vi.fn();
    const send = vi.fn();
    const menuCtx: MenuContext<BrowseCacheConfig> = {
      getConfig: async () => ({ enabled: true, cachePlaylists: false }),
      setConfig,
      refresh: vi.fn(),
      window: { webContents: { send } },
    };

    const items = await plugin.menu!(menuCtx);
    expect(items).toHaveLength(2);
    expect(items[0].type).toBe('checkbox');
    expect(items[0].checked).toBe(false);

    items[0].click?.({ checked: true });
    expect(setConfig).toHaveBeenCalledWith({ cachePlaylists: true });

    items[1].click?.({ checked: false });
    expect(send).toHaveBeenCalledWith(IPC_CLEAR_CACHE);
  });

  it('installs fetch hook on start, purges playlists when toggled off, clears on IPC, and restores fetch on stop', async () => {
    const ipcListeners = new Map<string, (...args: unknown[]) => unknown>();
    const rendererCtx: RendererContext<BrowseCacheConfig> = {
      getConfig: async () => ({ enabled: true, cachePlaylists: true }),
      setConfig: vi.fn(),
      ipc: {
        send: vi.fn(),
        invoke: vi.fn(async () => undefined),
        on: vi.fn((event, listener) => {
          ipcListeners.set(event, listener);
        }),
        removeAllListeners: vi.fn((event) => {
          ipcListeners.delete(event);
        }),
      },
    };

    const renderer = plugin.renderer!;
    if (typeof renderer === 'function') {
      throw new Error('Expected renderer lifecycle object');
    }

    await renderer.start!.call(renderer, rendererCtx);
    expect(window.fetch).not.toBe(networkFetch);

    // Cache both an album and a playlist
    const albumBody = JSON.stringify({ browseId: 'MPREb_test' });
    const playlistBody = JSON.stringify({ browseId: 'VL_test' });

    await window.fetch(BROWSE_URL, { method: 'POST', body: albumBody });
    await window.fetch(BROWSE_URL, { method: 'POST', body: playlistBody });
    await renderer.interceptor?.waitForPendingWrites();

    // Both should now hit cache
    const albumHit = await window.fetch(BROWSE_URL, { method: 'POST', body: albumBody });
    const playlistHit = await window.fetch(BROWSE_URL, { method: 'POST', body: playlistBody });
    expect(albumHit.headers.get(CACHE_HIT_HEADER)).toBe('HIT');
    expect(playlistHit.headers.get(CACHE_HIT_HEADER)).toBe('HIT');
    expect(networkFetch).toHaveBeenCalledTimes(2);

    // Disable playlist caching -> playlist entries should be purged, album stays cached
    await renderer.onConfigChange!.call(renderer, {
      enabled: true,
      cachePlaylists: false,
    });

    const playlistMiss = await window.fetch(BROWSE_URL, { method: 'POST', body: playlistBody });
    const albumStillHit = await window.fetch(BROWSE_URL, { method: 'POST', body: albumBody });
    expect(playlistMiss.headers.get(CACHE_HIT_HEADER)).toBeNull();
    expect(albumStillHit.headers.get(CACHE_HIT_HEADER)).toBe('HIT');
    expect(networkFetch).toHaveBeenCalledTimes(3);

    // Trigger IPC clear cache -> clears remaining entries and shows toast
    const clearHandler = ipcListeners.get(IPC_CLEAR_CACHE);
    expect(clearHandler).toBeDefined();
    await clearHandler!();

    expect(toastSpy).toHaveBeenCalledTimes(1);
    const albumAfterClear = await window.fetch(BROWSE_URL, { method: 'POST', body: albumBody });
    expect(albumAfterClear.headers.get(CACHE_HIT_HEADER)).toBeNull();
    expect(networkFetch).toHaveBeenCalledTimes(4);

    // Stop -> restores original fetch & unregisters IPC listener
    await renderer.stop!.call(renderer, rendererCtx);
    expect(window.fetch).toBe(networkFetch);
    expect(rendererCtx.ipc.removeAllListeners).toHaveBeenCalledWith(IPC_CLEAR_CACHE);
  });
});

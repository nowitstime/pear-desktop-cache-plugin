import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';

import { CACHE_HIT_HEADER } from '../src/plugins/browse-cache/constants';
import type { FetchTarget } from '../src/plugins/browse-cache/types';
import {
  installStandaloneBrowseCache,
  type StandaloneBrowseCacheController,
} from '../src/standalone';

const BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse';

describe('standalone browse-cache bundle', () => {
  it('tracks hit/miss stats, toggles playlist caching, clears, and stops cleanly', async () => {
    const idb = new IDBFactory();
    const networkFetch = vi.fn<typeof globalThis.fetch>(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const target: FetchTarget & {
      __pearBrowseCache?: StandaloneBrowseCacheController;
    } = {
      fetch: networkFetch,
      location: { origin: 'https://music.youtube.com' },
    };

    const controller = installStandaloneBrowseCache({
      target,
      indexedDB: idb,
      dbName: 'standalone_test_1',
      debug: false,
      silent: true,
    });

    expect(target.__pearBrowseCache).toBe(controller);
    expect(controller.status()).toMatchObject({
      installed: true,
      cachePlaylists: false,
      hits: 0,
      misses: 0,
    });

    const albumBody = JSON.stringify({ browseId: 'MPREb_stand1' });
    const playlistBody = JSON.stringify({ browseId: 'VL_stand1' });

    // Album miss -> hit
    await target.fetch(BROWSE_URL, { method: 'POST', body: albumBody });
    await controller.waitForPendingWrites();
    const albumHit = await target.fetch(BROWSE_URL, {
      method: 'POST',
      body: albumBody,
    });
    expect(albumHit.headers.get(CACHE_HIT_HEADER)).toBe('HIT');
    expect(controller.status()).toMatchObject({ hits: 1, misses: 1 });

    // Enable playlist caching -> miss -> hit -> disable -> purged
    await controller.setCachePlaylists(true);
    await target.fetch(BROWSE_URL, { method: 'POST', body: playlistBody });
    await controller.waitForPendingWrites();
    const plHit = await target.fetch(BROWSE_URL, {
      method: 'POST',
      body: playlistBody,
    });
    expect(plHit.headers.get(CACHE_HIT_HEADER)).toBe('HIT');

    await controller.setCachePlaylists(false);
    const plAfterDisable = await target.fetch(BROWSE_URL, {
      method: 'POST',
      body: playlistBody,
    });
    expect(plAfterDisable.headers.get(CACHE_HIT_HEADER)).toBeNull();

    // Clear removes album too
    await controller.clear();
    expect(controller.status().memoryEntries).toBe(0);

    // Stop restores original fetch and clears controller reference
    controller.stop();
    expect(target.fetch).toBe(networkFetch);
    expect(target.__pearBrowseCache).toBeUndefined();
  });

  it('replaces any previously installed standalone instance idempotently', () => {
    const idb = new IDBFactory();
    const networkFetch = vi.fn<typeof globalThis.fetch>();
    const target: FetchTarget & {
      __pearBrowseCache?: StandaloneBrowseCacheController;
    } = { fetch: networkFetch };

    const first = installStandaloneBrowseCache({
      target,
      indexedDB: idb,
      dbName: 'standalone_idempotent',
      silent: true,
    });
    const second = installStandaloneBrowseCache({
      target,
      indexedDB: idb,
      dbName: 'standalone_idempotent',
      silent: true,
    });

    expect(first.status().installed).toBe(false);
    expect(second.status().installed).toBe(true);
    expect(target.__pearBrowseCache).toBe(second);

    second.stop();
    expect(target.fetch).toBe(networkFetch);
  });
});

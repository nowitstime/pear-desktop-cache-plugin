import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';

import { CACHE_HIT_HEADER } from '../src/plugins/browse-cache/constants';
import { BrowseFetchInterceptor } from '../src/plugins/browse-cache/interceptor';
import { BrowseCacheStore } from '../src/plugins/browse-cache/storage';
import type { BrowseCacheConfig, FetchTarget } from '../src/plugins/browse-cache/types';

const BROWSE_URL = 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false';

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=UTF-8' },
  });
}

describe('BrowseFetchInterceptor', () => {
  it('caches album browse responses on miss and serves subsequent hits without network', async () => {
    const idb = new IDBFactory();
    const store = new BrowseCacheStore({ dbName: 'int_basic', indexedDB: idb });
    const networkFetch = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse({ header: { title: 'Test Album' } }),
    );
    const target: FetchTarget = {
      fetch: networkFetch,
      location: { origin: 'https://music.youtube.com' },
    };
    const config: BrowseCacheConfig = { enabled: true, cachePlaylists: false };

    const interceptor = new BrowseFetchInterceptor({
      store,
      getConfig: () => config,
      target,
    });
    interceptor.install();

    const body = JSON.stringify({ browseId: 'MPREb_album42' });

    // First call: network miss
    const res1 = await target.fetch(BROWSE_URL, { method: 'POST', body });
    expect(networkFetch).toHaveBeenCalledTimes(1);
    expect(res1.headers.get(CACHE_HIT_HEADER)).toBeNull();
    expect(await res1.json()).toEqual({ header: { title: 'Test Album' } });
    await interceptor.waitForPendingWrites();

    // Second & third calls: cache hits returning independent readable Responses
    const res2 = await target.fetch(BROWSE_URL, { method: 'POST', body });
    const res3 = await target.fetch(BROWSE_URL, { method: 'POST', body });
    expect(networkFetch).toHaveBeenCalledTimes(1);
    expect(res2.headers.get(CACHE_HIT_HEADER)).toBe('HIT');
    expect(res3.headers.get(CACHE_HIT_HEADER)).toBe('HIT');
    expect(await res2.json()).toEqual({ header: { title: 'Test Album' } });
    expect(await res3.json()).toEqual({ header: { title: 'Test Album' } });

    interceptor.uninstall();
    expect(target.fetch).toBe(networkFetch);
    store.close();
  });

  it('never caches dynamic feeds, continuations, or non-200 / non-JSON responses', async () => {
    const idb = new IDBFactory();
    const store = new BrowseCacheStore({ dbName: 'int_skip', indexedDB: idb });
    const networkFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { browseId?: string };
      if (parsed.browseId === 'MPREb_err') {
        return jsonResponse({ error: 'rate limited' }, 429);
      }
      if (parsed.browseId === 'MPREb_html') {
        return new Response('<html>oops</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        });
      }
      return jsonResponse({ ok: true });
    });

    const target: FetchTarget = { fetch: networkFetch };
    const interceptor = new BrowseFetchInterceptor({
      store,
      getConfig: () => ({ cachePlaylists: true }),
      target,
    });
    interceptor.install();

    // Dynamic feed
    const homeBody = JSON.stringify({ browseId: 'FEmusic_home' });
    await target.fetch(BROWSE_URL, { method: 'POST', body: homeBody });
    await target.fetch(BROWSE_URL, { method: 'POST', body: homeBody });
    expect(networkFetch).toHaveBeenCalledTimes(2);

    // Continuation
    const contBody = JSON.stringify({
      browseId: 'MPREb_album1',
      continuation: 'token123',
    });
    await target.fetch(BROWSE_URL, { method: 'POST', body: contBody });
    await target.fetch(BROWSE_URL, { method: 'POST', body: contBody });
    expect(networkFetch).toHaveBeenCalledTimes(4);

    // Non-200
    const errBody = JSON.stringify({ browseId: 'MPREb_err' });
    const errRes = await target.fetch(BROWSE_URL, { method: 'POST', body: errBody });
    expect(errRes.status).toBe(429);
    await interceptor.waitForPendingWrites();
    await target.fetch(BROWSE_URL, { method: 'POST', body: errBody });
    expect(networkFetch).toHaveBeenCalledTimes(6);

    // Non-JSON
    const htmlBody = JSON.stringify({ browseId: 'MPREb_html' });
    await target.fetch(BROWSE_URL, { method: 'POST', body: htmlBody });
    await interceptor.waitForPendingWrites();
    await target.fetch(BROWSE_URL, { method: 'POST', body: htmlBody });
    expect(networkFetch).toHaveBeenCalledTimes(8);

    interceptor.uninstall();
    store.close();
  });

  it('respects already-aborted AbortSignal instead of returning a cached hit', async () => {
    const idb = new IDBFactory();
    const store = new BrowseCacheStore({ dbName: 'int_abort', indexedDB: idb });
    const networkFetch = vi.fn<typeof globalThis.fetch>(async (_input, init) => {
      if (init?.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      return jsonResponse({ ok: true });
    });

    const target: FetchTarget = { fetch: networkFetch };
    const interceptor = new BrowseFetchInterceptor({
      store,
      getConfig: () => ({ cachePlaylists: false }),
      target,
    });
    interceptor.install();

    const body = JSON.stringify({ browseId: 'MPREb_abort1' });
    await target.fetch(BROWSE_URL, { method: 'POST', body });
    await interceptor.waitForPendingWrites();

    const controller = new AbortController();
    controller.abort();

    await expect(
      target.fetch(BROWSE_URL, { method: 'POST', body, signal: controller.signal }),
    ).rejects.toThrow('Aborted');
    expect(networkFetch).toHaveBeenCalledTimes(2);

    interceptor.uninstall();
    store.close();
  });

  it('fails open to network when store.get throws', async () => {
    const failingStore = {
      get: vi.fn(async () => {
        throw new Error('IDB corrupted');
      }),
      set: vi.fn(async () => {
        throw new Error('IDB write failed');
      }),
      delete: vi.fn(async () => {}),
      deleteByEntityType: vi.fn(async () => {}),
      clear: vi.fn(async () => {}),
      close: vi.fn(),
    };

    const networkFetch = vi.fn<typeof globalThis.fetch>(async () =>
      jsonResponse({ fallback: true }),
    );
    const target: FetchTarget = { fetch: networkFetch };
    const interceptor = new BrowseFetchInterceptor({
      store: failingStore,
      getConfig: () => ({ cachePlaylists: false }),
      target,
    });
    interceptor.install();

    const res = await target.fetch(BROWSE_URL, {
      method: 'POST',
      body: JSON.stringify({ browseId: 'UC_failopen' }),
    });
    await interceptor.waitForPendingWrites();

    expect(networkFetch).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual({ fallback: true });

    interceptor.uninstall();
  });

  it('guards against double-install and preserves original fetch on uninstall', () => {
    const store = new BrowseCacheStore({ indexedDB: null });
    const originalFetch = vi.fn<typeof globalThis.fetch>();
    const target: FetchTarget = { fetch: originalFetch };

    const interceptor = new BrowseFetchInterceptor({
      store,
      getConfig: () => ({ cachePlaylists: false }),
      target,
    });

    interceptor.install();
    const wrappedOnce = target.fetch;
    interceptor.install();
    expect(target.fetch).toBe(wrappedOnce);
    expect(interceptor.isInstalled()).toBe(true);

    interceptor.uninstall();
    expect(target.fetch).toBe(originalFetch);
    expect(interceptor.isInstalled()).toBe(false);
    store.close();
  });
});

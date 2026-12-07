import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';

import { BrowseCacheStore } from '../src/plugins/browse-cache/storage';
import type { CacheEntityType, CacheEntry } from '../src/plugins/browse-cache/types';

function makeEntry(
  overrides: Partial<CacheEntry> & { key: string },
): CacheEntry {
  const body = overrides.body ?? JSON.stringify({ id: overrides.key });
  const createdAt = overrides.createdAt ?? Date.now();
  return {
    key: overrides.key,
    browseId: overrides.browseId ?? overrides.key.split('::')[0],
    entityType: overrides.entityType ?? ('album' as CacheEntityType),
    body,
    contentType: overrides.contentType ?? 'application/json; charset=UTF-8',
    createdAt,
    expiresAt: overrides.expiresAt ?? createdAt + 60_000,
    lastAccessedAt: overrides.lastAccessedAt ?? createdAt,
    byteSize: overrides.byteSize ?? new TextEncoder().encode(body).byteLength,
  };
}

describe('BrowseCacheStore', () => {
  it('serves L1 hits and persists across cold starts via L2 IndexedDB', async () => {
    const idb = new IDBFactory();
    let clock = 1_000;

    const store1 = new BrowseCacheStore({
      dbName: 'test_persist',
      indexedDB: idb,
      now: () => clock,
    });

    const entry = makeEntry({ key: 'MPREb_1::default', createdAt: clock });
    await store1.set(entry);

    // L1 hit
    const hit1 = await store1.get('MPREb_1::default');
    expect(hit1?.body).toBe(entry.body);
    store1.close();

    // New store instance with empty L1 should recover from L2 and promote to L1
    const store2 = new BrowseCacheStore({
      dbName: 'test_persist',
      indexedDB: idb,
      now: () => clock,
    });

    expect(store2.getMemorySize()).toBe(0);
    const hit2 = await store2.get('MPREb_1::default');
    expect(hit2?.body).toBe(entry.body);
    expect(store2.getMemorySize()).toBe(1);
    store2.close();
  });

  it('expires entries once TTL elapses in both L1 and L2', async () => {
    const idb = new IDBFactory();
    let clock = 10_000;

    const store = new BrowseCacheStore({
      dbName: 'test_ttl',
      indexedDB: idb,
      now: () => clock,
    });

    await store.set(
      makeEntry({
        key: 'UC_artist::default',
        entityType: 'artist',
        createdAt: clock,
        expiresAt: clock + 5_000,
      }),
    );

    clock = 14_999;
    expect(await store.get('UC_artist::default')).not.toBeNull();

    clock = 15_000;
    expect(await store.get('UC_artist::default')).toBeNull();
    expect(store.getMemorySize()).toBe(0);
    store.close();
  });

  it('evicts least-recently-used entries when maxEntries is exceeded', async () => {
    const idb = new IDBFactory();
    let clock = 1_000;

    const store = new BrowseCacheStore({
      dbName: 'test_lru_count',
      indexedDB: idb,
      maxEntries: 2,
      maxMemoryEntries: 2,
      lastAccessedWriteThrottleMs: 0,
      now: () => clock,
    });

    await store.set(makeEntry({ key: 'MPREb_a::default', createdAt: clock }));
    clock += 10;
    await store.set(makeEntry({ key: 'MPREb_b::default', createdAt: clock }));

    // Touch 'a' so 'b' becomes the least-recently-used entry.
    clock += 10;
    expect(await store.get('MPREb_a::default')).not.toBeNull();
    // Allow async touch write to finish before eviction runs.
    await new Promise((r) => setTimeout(r, 15));

    clock += 10;
    await store.set(makeEntry({ key: 'MPREb_c::default', createdAt: clock }));

    expect(await store.get('MPREb_a::default')).not.toBeNull();
    expect(await store.get('MPREb_c::default')).not.toBeNull();
    expect(await store.get('MPREb_b::default')).toBeNull();
    store.close();
  });

  it('evicts oldest entries when maxBytes budget is exceeded', async () => {
    const idb = new IDBFactory();
    let clock = 1_000;

    const store = new BrowseCacheStore({
      dbName: 'test_lru_bytes',
      indexedDB: idb,
      maxEntries: 50,
      maxBytes: 250,
      maxEntryBytes: 200,
      now: () => clock,
    });

    const payload100 = 'x'.repeat(100);
    await store.set(
      makeEntry({ key: 'MPREb_1::default', body: payload100, createdAt: clock }),
    );
    clock += 10;
    await store.set(
      makeEntry({ key: 'MPREb_2::default', body: payload100, createdAt: clock }),
    );
    clock += 10;
    // Adding a 3rd 100-byte entry pushes total to 300 > 250, evicting entry 1.
    await store.set(
      makeEntry({ key: 'MPREb_3::default', body: payload100, createdAt: clock }),
    );

    expect(await store.get('MPREb_1::default')).toBeNull();
    expect(await store.get('MPREb_2::default')).not.toBeNull();
    expect(await store.get('MPREb_3::default')).not.toBeNull();
    store.close();
  });

  it('skips storing single entries exceeding maxEntryBytes', async () => {
    const idb = new IDBFactory();
    const store = new BrowseCacheStore({
      dbName: 'test_max_entry',
      indexedDB: idb,
      maxEntryBytes: 50,
    });

    await store.set(
      makeEntry({ key: 'MPREb_huge::default', body: 'a'.repeat(100) }),
    );

    expect(await store.get('MPREb_huge::default')).toBeNull();
    store.close();
  });

  it('purges entries selectively by entityType and clears everything on clear()', async () => {
    const idb = new IDBFactory();
    const store = new BrowseCacheStore({
      dbName: 'test_purge',
      indexedDB: idb,
    });

    await store.set(
      makeEntry({ key: 'MPREb_1::default', entityType: 'album' }),
    );
    await store.set(
      makeEntry({ key: 'VL_1::default', entityType: 'playlist' }),
    );
    await store.set(
      makeEntry({ key: 'VL_2::default', entityType: 'playlist' }),
    );

    await store.deleteByEntityType('playlist');
    expect(await store.get('VL_1::default')).toBeNull();
    expect(await store.get('VL_2::default')).toBeNull();
    expect(await store.get('MPREb_1::default')).not.toBeNull();

    await store.clear();
    expect(await store.get('MPREb_1::default')).toBeNull();
    store.close();
  });

  it('fails open gracefully when IndexedDB is unavailable', async () => {
    const store = new BrowseCacheStore({
      indexedDB: null,
      maxMemoryEntries: 10,
    });

    const entry = makeEntry({ key: 'MPREb_mem::default' });
    await expect(store.set(entry)).resolves.toBeUndefined();
    expect((await store.get('MPREb_mem::default'))?.body).toBe(entry.body);
    await expect(store.clear()).resolves.toBeUndefined();
    expect(await store.get('MPREb_mem::default')).toBeNull();
    store.close();
  });
});
